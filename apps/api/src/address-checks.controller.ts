import { Optional } from '@nestjs/common';
import { IntegrationMonitor } from './integration-monitor.service';
import { BadRequestException, Body, Controller, Post, Res, UnprocessableEntityException } from '@nestjs/common';
import { addressLimit, withThrottle, type ThrottleReply } from './address-throttle';
import { CoverageService } from './coverage.service';
import { PrismaService } from './prisma.service';
import { AddressCheckDto } from './public.dto';
import { DadataService } from './dadata.service';
import { readDadataSuggestion } from './coverage.service';
import { mapAddressCheckPublicResult } from './address-check-result';
import { publishedAddressCities, servingEntities } from './serving-publication-context';
import { addressEvidence, isHouse } from './lead-address-policy';
import { accountAddressCity, accountPublicSource } from './account-public-source';

@Controller('address-checks')
export class AddressChecksController {
  constructor(
    private readonly coverage: CoverageService,
    private readonly prisma: PrismaService,
    private readonly dadata: DadataService,
    @Optional() private readonly monitor?: IntegrationMonitor,
  ) {}

  @Post()
  async check(@Body() body: AddressCheckDto, @Res({ passthrough: true }) reply?: ThrottleReply) {
    if (body.website) throw new BadRequestException('Некорректный запрос');
    if (typeof body.address !== 'string' || !body.address.trim()) {
      throw new BadRequestException('Адрес обязателен');
    }

    const global = body.pageScope === 'GLOBAL' ? await accountPublicSource(this.prisma, body.siteSlug || 'domru-site', body.pageSlug) : null;
    const root = !!body.addressSession && !body.citySlug && !body.pageSlug && !global;
    const serving = global || root ? null : await servingEntities(this.prisma, body.siteSlug || 'domru-site', body.citySlug ?? 'kazan', body.pageSlug);
    const workingSite = serving || global ? null : await this.prisma.site.findUnique({ where: { slug: body.siteSlug || 'domru-site' } });
    if (!serving && !global && workingSite?.status !== 'PUBLISHED') throw new BadRequestException('Сайт недоступен');
    const site = global?.site ?? serving?.site ?? workingSite;
    if (!site) throw new BadRequestException('Сайт недоступен');
    let city: { id: string; slug: string } | null = global || root ? null : serving?.city ?? await this.prisma.city.findFirst({
      where: { siteId: site.id, slug: body.citySlug ?? 'kazan', status: 'PUBLISHED' },
    });
    if (!global && !root && !city) throw new BadRequestException('Город недоступен');
    const page = global?.page ?? (serving ? serving.page : body.pageSlug && city ? await this.prisma.page.findFirst({ where: { cityId: city.id, slug: body.pageSlug, status: 'PUBLISHED' } }) : null);
    if (body.pageSlug && !page) throw new BadRequestException('Страница недоступна');
    const selectedSuggestion = readDadataSuggestion(body.suggestion);
    const normalizedSuggestion = selectedSuggestion ? await withThrottle(this.dadata.clean(selectedSuggestion), reply) : null;
    const normalizedHouse = normalizedSuggestion && typeof normalizedSuggestion.data.house === 'string'
      ? normalizedSuggestion.data.house.trim()
      : '';
    if (normalizedSuggestion && !normalizedHouse) {
      throw new UnprocessableEntityException('Выберите адрес с номером дома');
    }
    const cleanedResult = normalizedSuggestion && typeof normalizedSuggestion.data.result === 'string'
      ? normalizedSuggestion.data.result.trim()
      : '';
    const normalizedAddress = cleanedResult || normalizedSuggestion?.value || body.address.trim();
    if (body.addressSession) {
      if (!isHouse(normalizedSuggestion)) throw new UnprocessableEntityException('Выберите дом без квартиры');
      const cities = global?.cities ?? await publishedAddressCities(this.prisma, body.siteSlug || 'domru-site', site.id);
      city = accountAddressCity(cities, normalizedSuggestion.data);
    } else if (global) {
      if (!normalizedSuggestion) throw new BadRequestException('Выберите структурированный адрес с домом');
      city = accountAddressCity(global.cities, normalizedSuggestion.data);
    }
    if (!city) throw new BadRequestException('Город недоступен');
    const limited = await this.monitor?.coverageLimit?.();
    if (limited) addressLimit(reply, limited);
    const result = await this.coverage.check({
      address: normalizedAddress,
      suggestion: normalizedSuggestion,
      citySlug: city.slug,
      objectType: body.objectType ?? 'apartment',
    });
    if(body.addressSession) await this.monitor?.record('coverage',body.addressSession,
      ['AVAILABLE','UNAVAILABLE'].includes(result.status),result.retryAfter!==undefined,
      result.retryAfter ? Date.now()+result.retryAfter*1000 : 0).catch(()=>{});
    if (result.retryAfter !== undefined) addressLimit(reply, result.retryAfter);
    const evidence = body.addressSession && normalizedSuggestion
      ? addressEvidence({ siteId: site.id, cityId: city.id, address: normalizedAddress, objectType: body.objectType ?? 'apartment' },
        normalizedSuggestion, body.addressSession, result.status === 'AVAILABLE') : null;
    const check = await this.prisma.addressCheck.create({
      data: {
        ...evidence?.stored,
        ...(evidence ? { sourceContext: { citySlug: global ? null : body.citySlug ?? null, pageSlug: body.pageSlug ?? null } } : {}),
        siteId: site.id,
        cityId: city.id,
        pageId: page?.id,
        address: normalizedAddress,
        objectType: body.objectType ?? 'apartment',
        status: result.status,
        response: result.providerResponse as object | undefined,
      },
    });
    const receipt = mapAddressCheckPublicResult(result, {
      checkId: check.id,
      address: normalizedAddress,
      citySlug: city.slug,
    });
    return { ...receipt, ...evidence?.receipt };
  }
}
